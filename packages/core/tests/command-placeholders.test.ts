/**
 * #435: a command that is not meant to be run as written is not a missing command. A
 * placeholder argument (`bun run X`, `bun file.ts`, `python script.py`, `path/to/x`), a
 * sentence that offers the command as an example ("For example, …", "Example: …"), or
 * one that calls the file it runs "your script" or "a file" illustrates how a command is
 * written. A real name that is missing is still reported, whatever the words around it.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

/** Command and package-script findings, as `line severity title`. */
async function commandFindings(repoPath: string): Promise<string[]> {
  const report = await scan({ repoPath });
  return report.issues
    .filter((i) => i.category === 'command_validity' || i.id.startsWith('manifest-missing-script'))
    .map((i) => `${i.locations[0]?.startLine ?? '-'} ${i.severity} ${i.title}`);
}

async function findingsFor(agents: string): Promise<string[]> {
  const repo = makeTempRepo('promptci-cmd-placeholders-');
  try {
    writeFile(repo, 'package.json', '{ "scripts": { "build": "tsc", "test": "vitest" } }');
    writeFile(repo, 'AGENTS.md', agents);
    return (await commandFindings(repo)).map((f) => f.replace(/^\S+ /, ''));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

const missing = (cmd: string): string => `warning Possible reference to missing command or file: \`${cmd}\``;

describe('fixture-cmd-placeholders (#435)', () => {
  it('still reports real names that are missing, next to the words a placeholder is read by', async () => {
    expect(await commandFindings(path.join(EXAMPLES, 'fixture-cmd-placeholders'))).toEqual([
      '7 warning Possible reference to missing command or file: `pnpm run lint`',
      // "a file" names what is formatted, not the script that runs: a package script is always judged.
      '8 warning Possible reference to missing command or file: `pnpm run format`',
      // "Usage:" is not an example label.
      '9 warning Possible reference to missing command or file: `node scripts/release.mjs`',
      '16 warning Possible reference to missing command or file: `python tools/check_data.py`',
    ]);
  });

  it('stays clean on placeholders, example sentences and "your script"', async () => {
    expect(await commandFindings(path.join(EXAMPLES, 'fixture-cmd-placeholders-clean'))).toEqual([]);
  });
});

describe('placeholder arguments (#435)', () => {
  it.each([
    ['Run `bun run X` for any script.', 'single capital letter'],
    ['Run `pnpm run NAME`.', 'capitalised meta-word'],
    ['Run `bun file.ts`.', 'generic file name'],
    ['Run `./script.sh`.', 'generic script name'],
    ['Run `node path/to/tool.mjs`.', 'path/to/'],
    ['```bash\npython script.py\n```', 'generic name in a shell fence'],
  ])('%s is not reported (%s)', async (line) => {
    expect(await findingsFor(`# X\n\n${line}\n`)).toEqual([]);
  });

  it('reports a real name that is missing, however short', async () => {
    expect(await findingsFor('# X\n\nRun `pnpm run lint`.\n')).toEqual([missing('pnpm run lint')]);
    expect(await findingsFor('# X\n\nRun `pnpm run x`.\n')).toEqual([missing('pnpm run x')]);
    expect(await findingsFor('# X\n\nRun `python scripts/script.py`.\n')).toEqual([missing('python scripts/script.py')]);
  });
});

describe('sentence roles (#435, #412)', () => {
  it('does not report a command its sentence offers as an example', async () => {
    expect(await findingsFor('# X\n\nFor example, run `npm run demo` to try it.\n')).toEqual([]);
    expect(await findingsFor('# X\n\n- Example: `node demo/server.mjs`\n')).toEqual([]);
  });

  it('does not report a file the sentence calls the reader\'s own or an arbitrary one', async () => {
    expect(await findingsFor('# X\n\nRun your script with `python train.py`.\n')).toEqual([]);
    expect(await findingsFor('# X\n\nTo debug a file, use `node --inspect app.mjs`.\n')).toEqual([missing('node --inspect app.mjs')]);
    expect(await findingsFor('# X\n\nDebug a file with `node --inspect app.mjs`.\n')).toEqual([]);
  });

  it('still reports a directive, a description and a bare label that are not examples', async () => {
    expect(await findingsFor('# X\n\nRun a lint script with `pnpm run lint`.\n')).toEqual([missing('pnpm run lint')]);
    expect(await findingsFor('# X\n\nThe docs build with `pnpm run docs`.\n')).toEqual([missing('pnpm run docs')]);
    expect(await findingsFor('# X\n\n- Usage: `node scripts/release.mjs`\n')).toEqual([missing('node scripts/release.mjs')]);
  });

  it('keeps a script in an example sentence away from the package-script check too', async () => {
    // command-validity judged the occurrence, so manifest-consistency does not report it either.
    expect(await findingsFor('# X\n\nFor example, `npm run demo` starts a demo.\n')).toEqual([]);
  });
});

describe('package-script check (#435)', () => {
  it('does not read `bun file.ts` as a script named "file"', async () => {
    expect(await findingsFor('# X\n\nRun files with `bun file.ts`.\n')).toEqual([]);
    expect(await findingsFor('# X\n\nRun `bun tools/gen.ts` after edits.\n')).toEqual([missing('bun tools/gen.ts')]);
  });
});
