/**
 * #378: monorepo and package-relative path references, found by the held-out
 * precision check. Each shape that now resolves is paired with a near miss that
 * must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { hasTemplateSegment, statedAbsentNames } from '../src/reference-context.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/fixture-monorepo-refs',
);

describe('reference-context helpers (#378)', () => {
  it('reads only a span written straight after "has no" or "there is no" as absent', () => {
    expect(statedAbsentNames('The repo has no `CLAUDE.md`; read this file.')).toEqual(['CLAUDE.md']);
    expect(statedAbsentNames('There is no `docs/old.md` any more.')).toEqual(['docs/old.md']);
    expect(statedAbsentNames('Read `docs/x.md`; it has no index.')).toEqual([]);
    expect(statedAbsentNames('Check that `docs/x.md` has no broken links.')).toEqual([]);
    // Second-pass review: the span must end the clause, and must not be cited again on the line.
    expect(statedAbsentNames('The `docs/a.md` has no `docs/b.md` section.')).toEqual([]);
    expect(statedAbsentNames('The repo has no `docs/s.md`; see also `docs/s.md` for steps.')).toEqual([]);
    expect(statedAbsentNames('If the repo has no `docs/s.md`, create it.')).toEqual(['docs/s.md']);
  });

  it('treats Your-names, <kind>-name stand-ins, v-prefixed dates and path/to/ as templates', () => {
    expect(hasTemplateSegment('nodes/YourService/')).toBe(true);
    expect(hasTemplateSegment('skills/skill-name/SKILL.md')).toBe(true);
    expect(hasTemplateSegment('versions/vYYYY_MM_DD.py')).toBe(true);
    expect(hasTemplateSegment('path/to/file.ts')).toBe(true);
    // Near misses: real names.
    expect(hasTemplateSegment('nodes/Yourls/')).toBe(false);
    expect(hasTemplateSegment('skills/display-name/SKILL.md')).toBe(false);
    expect(hasTemplateSegment('docs/host-name.md')).toBe(false);
    expect(hasTemplateSegment('versions/v2020_01_01.py')).toBe(false);
    expect(hasTemplateSegment('path/to.md')).toBe(false);
    // A <kind>-name stand-in is a lower-case directory, never a file or another casing.
    expect(hasTemplateSegment('src/app_name.py')).toBe(false);
    expect(hasTemplateSegment('skills/Skill-Name/SKILL.md')).toBe(false);
  });
});

describe('fixture-monorepo-refs', () => {
  it('reports only the genuinely broken references', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE });
    const deadRefs = report.issues
      .filter((i) => i.id.startsWith('dead-ref-'))
      .map((i) => `${path.relative(FIXTURE, i.locations?.[0]?.filePath ?? '').replace(/\\/g, '/')}: ${i.evidence[0]}`)
      .sort();
    expect(deadRefs).toEqual([
      'AGENTS.md: Reference: @acme/widgets/src/gone.ts',
      'AGENTS.md: Reference: `acmelib/cli/gone.py`',
      'AGENTS.md: Reference: `docs/guide.md`',
      'AGENTS.md: Reference: `docs/missing-notes.md`',
      'AGENTS.md: Reference: `lib/helpers.py`',
      'AGENTS.md: Reference: `nodes/Yourls/`',
      'AGENTS.md: Reference: `scripts/deploy.sh`',
      'AGENTS.md: Reference: `skills/display-name/SKILL.md`',
      'AGENTS.md: Reference: `tests/runner_script.py`',
      'AGENTS.md: Reference: `util/helper.py`',
      'AGENTS.md: Reference: `utils/old.ts`',
      'AGENTS.md: Reference: `versions/v2020_01_01.py`',
      'py/sample_pkg/AGENTS.md: Reference: `log/handler.py`',
      'py/sample_pkg/AGENTS.md: Reference: `plugins/discovery.py`',
    ]);
  });

  it('never resolves a path into a sibling package, from the root or from a nested package', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE });
    const guide = report.issues.find((i) => i.id.startsWith('dead-ref-') && i.evidence[0] === 'Reference: `docs/guide.md`');
    // `docs/guide.md` exists only in packages/widgets-lib/docs/ and py/other_pkg/docs/.
    expect(guide?.filePaths.map((p) => path.relative(FIXTURE, p).replace(/\\/g, '/')).sort()).toEqual([
      'AGENTS.md',
      'py/sample_pkg/AGENTS.md',
    ]);
    // The same `log/handler.py` resolves in its own package (py/other_pkg/AGENTS.md, src tree)
    // and is reported from the sibling py/sample_pkg/AGENTS.md.
    const handler = report.issues.find((i) => i.evidence[0] === 'Reference: `log/handler.py`');
    expect(handler?.filePaths.map((p) => path.relative(FIXTURE, p).replace(/\\/g, '/'))).toEqual([
      'py/sample_pkg/AGENTS.md',
    ]);
  });

  it('reads skill placeholders as examples, except under the skill\'s own bundle directories', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE });
    const skillRefs = report.issues
      .filter((i) => i.id.startsWith('ai-config-skill-dead-ref-'))
      .map((i) => i.evidence[0])
      .sort();
    expect(skillRefs).toEqual(['Reference: scripts/foo.py', 'Reference: scripts/food.py']);
  });

  it('places commands in the enclosing package and still reports the broken ones', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE });
    const commands = report.issues
      .filter((i) => i.id.startsWith('cmd-validity-'))
      .map((i) => `${path.relative(FIXTURE, i.locations?.[0]?.filePath ?? '').replace(/\\/g, '/')}: ${i.title}`)
      .sort();
    expect(commands).toEqual([
      'packages/widgets-lib/tests/bench/AGENTS.md: Command may need a working directory: `npm run lint:only`',
      'packages/widgets-lib/tests/bench/AGENTS.md: Possible reference to missing command or file: `./gone-notes.ts`',
      'packages/widgets-lib/tests/bench/AGENTS.md: Possible reference to missing command or file: `npm run no-such-script`',
    ]);
  });
});
