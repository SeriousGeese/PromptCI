/**
 * #282: JVM framework pack (Maven / Gradle).
 *
 * Fixtures: examples/fixture-jvm-pack (tool and version mismatches),
 * examples/fixture-jvm-pack-missing-tests (missing test command; it is
 * suppressed in the first fixture by the tool mismatch) and
 * examples/fixture-jvm-pack-clean (must stay clean).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectJvm } from '../src/frameworks/jvm.js';
import { buildRepoContext } from '../src/repo-context.js';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-jvm-'));
  tmpDirs.push(root);
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), body);
  }
  return root;
}

async function ids(files: Record<string, string>): Promise<string[]> {
  return detectJvm(await buildRepoContext({ repoPath: repo(files) })).map((i) => i.id).sort();
}

const POM = (release?: string) =>
  `<project><modelVersion>4.0.0</modelVersion>${release ? `<properties><maven.compiler.release>${release}</maven.compiler.release></properties>` : ''}</project>\n`;
const GRADLE = (version?: string) =>
  `plugins { java }\n${version ? `java { toolchain { languageVersion = JavaLanguageVersion.of(${version}) } }\n` : ''}`;

describe('JVM pack fixtures (#282)', () => {
  it('fixture-jvm-pack reports the build tool and Java version mismatches', async () => {
    const issues = detectJvm(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-jvm-pack') }));
    expect(issues.map((i) => i.id).sort()).toEqual(['jvm-build-tool-mismatch', 'jvm-java-version-mismatch']);
    const version = issues.find((i) => i.id === 'jvm-java-version-mismatch')!;
    expect(version.summary).toContain('Java 17');
    expect(version.summary).toContain('build.gradle.kts targets Java 21');
    expect(version.locations[0]!.startLine).toBe(5);
  });

  it('fixture-jvm-pack-missing-tests reports only the missing test command, naming the Windows wrapper', async () => {
    const issues = detectJvm(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-jvm-pack-missing-tests') }));
    expect(issues.map((i) => i.id)).toEqual(['jvm-missing-test-commands']);
    expect(issues[0]!.recommendation).toContain('"mvnw.cmd verify"');
  });

  it('fixture-jvm-pack-clean produces no pack finding and no missing-setup finding', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-jvm-pack-clean') });
    expect(report.issues.filter((i) => i.id.startsWith('jvm-'))).toEqual([]);
    expect(report.issues.filter((i) => i.title === 'No setup or validation commands found')).toEqual([]);
  });
});

describe('detectJvm (#282)', () => {
  it('is off without a root build file, whatever the prose says', async () => {
    expect(await ids({ 'AGENTS.md': 'Run `mvn verify`. Uses Java 8 and `./gradlew test`.\n' })).toEqual([]);
  });

  it('asks for a test command, naming the wrapper when one is committed', async () => {
    const root = repo({ 'pom.xml': POM(), mvnw: '#!/bin/sh\n', 'AGENTS.md': '# Rules\n\nKeep changes small.\n' });
    const [issue] = detectJvm(await buildRepoContext({ repoPath: root }));
    expect(issue!.id).toBe('jvm-missing-test-commands');
    expect(issue!.recommendation).toContain('./mvnw verify');
  });

  it.each([
    ['`mvn test`', POM()],
    ['`./mvnw -B clean verify`', POM()],
    ['Run ./gradlew check before finishing.', GRADLE()],
    ['`gradle build`', GRADLE()],
    ['`./gradlew :app:testDebugUnitTest`', GRADLE()],
    ['`./gradlew jvmTest`', GRADLE()],
    ['`gradlew.bat integrationTest`', GRADLE()],
    ['`mvnw.cmd verify`', POM()],
  ])('accepts %s as a test command', async (text, build) => {
    const buildFile = build.startsWith('<project') ? 'pom.xml' : 'build.gradle';
    expect(await ids({ [buildFile]: build, 'AGENTS.md': `${text}\n` })).toEqual([]);
  });

  it('reports no tool mismatch when the repository has both build systems', async () => {
    expect(
      await ids({ 'pom.xml': POM(), 'build.gradle': GRADLE(), 'AGENTS.md': 'Run `mvn verify`.\n' }),
    ).toEqual([]);
  });

  it('reports no tool mismatch when the right tool is also named', async () => {
    expect(
      await ids({ 'build.gradle': GRADLE(), 'AGENTS.md': 'Run `./gradlew test`. The old `mvn package` flow is gone.\n' }),
    ).toEqual([]);
  });

  it('reads 1.8 as Java 8 and accepts any matching mention', async () => {
    expect(await ids({ 'pom.xml': POM('8'), 'AGENTS.md': 'Targets Java 1.8. Run `mvn verify`.\n' })).toEqual([]);
    expect(
      await ids({ 'pom.xml': POM('21'), 'AGENTS.md': 'Moved from Java 17 to JDK 21. Run `mvn verify`.\n' }),
    ).toEqual([]);
  });

  it('reads "Java 11+", "Java 11 or later" and "at least Java 11" as minimums', async () => {
    for (const text of ['Java 11+', 'Java 11 or later', 'JDK 11 and newer', 'at least Java 11']) {
      expect(await ids({ 'pom.xml': POM('17'), 'AGENTS.md': `Needs ${text}. Run \`mvn verify\`.\n` })).toEqual([]);
    }
    expect(await ids({ 'pom.xml': POM('11'), 'AGENTS.md': 'Needs Java 17+. Run `mvn verify`.\n' })).toEqual([
      'jvm-java-version-mismatch',
    ]);
    expect(await ids({ 'pom.xml': POM('17'), 'AGENTS.md': 'Needs Java 11. Run `mvn verify`.\n' })).toEqual([
      'jvm-java-version-mismatch',
    ]);
  });

  it.each(['`mvnw.cmd -B verify`', '`./gradlew :app:testDebugUnitTest`'])(
    'does not report "No setup or validation commands found" for %s',
    async (text) => {
      const report = await scan({ repoPath: repo({ 'pom.xml': POM(), 'AGENTS.md': `# Rules\n\nRun ${text} before finishing.\n` }) });
      expect(report.issues.filter((i) => i.title === 'No setup or validation commands found')).toEqual([]);
    },
  );

  it('names gradlew.bat when it is the only wrapper', async () => {
    const root = repo({ 'build.gradle': GRADLE(), 'gradlew.bat': '@echo off\n', 'AGENTS.md': '# Rules\n' });
    expect(detectJvm(await buildRepoContext({ repoPath: root }))[0]!.recommendation).toContain('"gradlew.bat test"');
  });

  it('does not compare when the build declares no Java version, or the prose names none', async () => {
    expect(await ids({ 'pom.xml': POM(), 'AGENTS.md': 'Java 11. Run `mvn verify`.\n' })).toEqual([]);
    expect(await ids({ 'pom.xml': POM('21'), 'AGENTS.md': 'JavaScript 5 tooling. Run `mvn verify`.\n' })).toEqual([]);
  });

  it('reads the Java version from the release element and from a Gradle toolchain', async () => {
    expect(
      await ids({
        'pom.xml': '<project><build><plugins><plugin><configuration><release>17</release></configuration></plugin></plugins></build></project>',
        'AGENTS.md': 'Uses Java 11. Run `mvn verify`.\n',
      }),
    ).toEqual(['jvm-java-version-mismatch']);
    expect(await ids({ 'build.gradle.kts': GRADLE('17'), 'AGENTS.md': 'Uses JDK 21. Run `./gradlew test`.\n' })).toEqual([
      'jvm-java-version-mismatch',
    ]);
  });
});
