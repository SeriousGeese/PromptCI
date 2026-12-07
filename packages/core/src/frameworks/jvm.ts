/**
 * JVM framework pack (issue #282): Java and Kotlin projects built with Maven or
 * Gradle. Read from local files only, and enabled only by a build file at the
 * repository root (`pom.xml`, `build.gradle`, `build.gradle.kts`,
 * `settings.gradle`, `settings.gradle.kts`), never by prose: "Java" and "build"
 * are ordinary words.
 *
 *  1. Missing build/test commands: no instruction file names a Maven or Gradle
 *     command that runs the tests (`mvn test`, `mvn verify`, `./gradlew test`,
 *     `gradle check`, ...).
 *  2. Build tool mismatch: instructions give Maven commands in a Gradle-only
 *     repository, or Gradle commands in a Maven-only one, and none for the tool
 *     the repository uses. Only commands in backticks count, as in the Go pack.
 *  3. Java version mismatch: instructions name a Java version ("Java 17",
 *     "JDK 21") and none of the versions they name is the one the build
 *     targets (a minimum, "Java 11+" / "Java 11 or later", agrees with any
 *     target at or above it): Maven `maven.compiler.release` / `<release>`, or a Gradle
 *     toolchain `JavaLanguageVersion.of(N)`. A build that declares neither is
 *     not compared.
 *
 * Deterministic and offline; findings are cautiously worded.
 */
import type { RepoContext } from '../repo-context.js';
import type { InstructionFile, PromptCiIssue } from '../types.js';
import { readTextWithinRoot } from '../ai-config.js';
import { treeFor } from '../repo-tree.js';

const GRADLE_BUILD_FILES = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'];

// Bounded gaps keep every pattern linear on hostile single-line input.
const MAVEN_TEST_RE = /(?:^|[\s`(])(?:\.\/)?mvnw?(?:\.cmd)?\s[^\n`]{0,80}?\b(?:test|verify|install|package)\b/im;
/** Any task whose name contains "test" counts: `testDebugUnitTest` (Android), `jvmTest` (KMP), `integrationTest`. */
const GRADLE_TEST_RE = /(?:^|[\s`(])(?:\.\/)?gradlew?(?:\.bat)?\s[^\n`]{0,80}?\b(?:\w{0,40}[Tt]est\w{0,40}|check|build)\b/im;
const MAVEN_CMD_IN_TICKS_RE = /`(?:\.\/)?mvnw?(?:\.cmd)?\s[^`\n]{0,120}`/i;
const GRADLE_CMD_IN_TICKS_RE = /`(?:\.\/)?gradlew?(?:\.bat)?\s[^`\n]{0,120}`/i;
/** "Java 17", "Java 1.8", "JDK 21", "JDK17". Not "JavaScript 5" (the word must end at "Java"). */
const JAVA_VERSION_RE = /\b(?:Java|JDK)\s?(\d{1,2}(?:\.\d{1,2})?)\b/gi;
/** "Java 11+", "Java 11 or later": a minimum, not an exact version. */
const FLOOR_AFTER_RE = /^(?:\+|\s{0,3}(?:or|and)\s{1,3}(?:later|newer|above|higher|up)\b)/i;
/** "at least Java 11", "minimum Java 11". */
const FLOOR_BEFORE_RE = /\b(?:at\s+least|minimum(?:\s+of)?)\s{1,3}$/i;

type JvmBuild = { tool: 'maven' | 'gradle' | 'both'; javaVersion?: string; versionSource?: string; wrapperCmd?: string };

/** "1.8" -> "8", "17" -> "17", "17.0" -> "17". */
function javaMajor(v: string): string {
  const [a, b] = v.split('.');
  return a === '1' && b !== undefined ? b : a!;
}

function readBuild(context: RepoContext): JvmBuild | undefined {
  const tree = treeFor(context);
  const hasPom = tree.isFile('pom.xml');
  const gradleFiles = GRADLE_BUILD_FILES.filter((f) => tree.isFile(f));
  if (!hasPom && gradleFiles.length === 0) return undefined;
  const tool = hasPom && gradleFiles.length > 0 ? 'both' : hasPom ? 'maven' : 'gradle';
  const build: JvmBuild = { tool };
  // Unix script first; a Windows-only wrapper (mvnw.cmd, gradlew.bat) is named as such.
  const wrapper = tool === 'maven' ? ['mvnw', 'mvnw.cmd'] : tool === 'gradle' ? ['gradlew', 'gradlew.bat'] : [];
  const script = wrapper.find((w) => tree.isFile(w));
  if (script) build.wrapperCmd = script.includes('.') ? script : `./${script}`;

  if (hasPom) {
    const pom = readTextWithinRoot(context.repoRoot, 'pom.xml') ?? '';
    const m =
      /<maven\.compiler\.release>\s*(\d{1,2}(?:\.\d{1,2})?)\s*<\/maven\.compiler\.release>/.exec(pom) ??
      /<release>\s*(\d{1,2}(?:\.\d{1,2})?)\s*<\/release>/.exec(pom);
    if (m) {
      build.javaVersion = javaMajor(m[1]!);
      build.versionSource = 'pom.xml';
    }
  }
  if (build.javaVersion === undefined) {
    for (const f of gradleFiles.filter((g) => g.startsWith('build.'))) {
      const m = /JavaLanguageVersion\.of\(\s*(\d{1,2})\s*\)/.exec(readTextWithinRoot(context.repoRoot, f) ?? '');
      if (m) {
        build.javaVersion = m[1]!;
        build.versionSource = f;
        break;
      }
    }
  }
  return build;
}

function lineOf(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
}

export function detectJvm(context: RepoContext): PromptCiIssue[] {
  const build = readBuild(context);
  if (!build) return [];
  const { files } = context;
  const combined = files.map((f) => f.content).join('\n');
  const allFilePaths = files.map((f) => f.path);
  const issues: PromptCiIssue[] = [];

  const usesMaven = build.tool !== 'gradle';
  const usesGradle = build.tool !== 'maven';
  const mavenCmd = build.tool === 'maven' && build.wrapperCmd ? `${build.wrapperCmd} verify` : 'mvn verify';
  const gradleCmd = build.tool === 'gradle' && build.wrapperCmd ? `${build.wrapperCmd} test` : 'gradle test';
  const preferred = build.tool === 'gradle' ? gradleCmd : mavenCmd;

  let mismatch = false;
  // 2. Build tool mismatch (single-tool repositories only).
  if (build.tool !== 'both') {
    const wrongRe = build.tool === 'gradle' ? MAVEN_CMD_IN_TICKS_RE : GRADLE_CMD_IN_TICKS_RE;
    const rightRe = build.tool === 'gradle' ? GRADLE_CMD_IN_TICKS_RE : MAVEN_CMD_IN_TICKS_RE;
    if (!rightRe.test(combined)) {
      const hit = files
        .map((f) => ({ f, m: wrongRe.exec(f.content) }))
        .find((x): x is { f: InstructionFile; m: RegExpExecArray } => x.m !== null);
      if (hit) {
        const used = build.tool === 'gradle' ? 'Gradle' : 'Maven';
        const named = build.tool === 'gradle' ? 'Maven' : 'Gradle';
        const line = lineOf(hit.f.content, hit.m.index);
        mismatch = true;
        issues.push({
          id: 'jvm-build-tool-mismatch',
          severity: 'warning',
          category: 'conflict',
          title: `Possible build tool mismatch: instructions use ${named} but the project builds with ${used}`,
          summary: `${hit.f.path} gives the ${named} command ${hit.m[0]}, but the repository root has only ${used} build files and no instruction names a ${used} command.`,
          filePaths: [hit.f.path],
          locations: [{ filePath: hit.f.path, startLine: line, endLine: line }],
          evidence: [`Instruction command: ${hit.m[0]}`, `Build files: ${used} only`],
          recommendation: `Replace the ${named} command with its ${used} equivalent (for tests, "${preferred}").`,
          confidence: 0.7,
        });
      }
    }
  }

  // 1. Missing build/test commands; the mismatch above already covers instructions
  // that only name the other tool's commands.
  const hasTestCmd = (usesMaven && MAVEN_TEST_RE.test(combined)) || (usesGradle && GRADLE_TEST_RE.test(combined));
  if (!hasTestCmd && !mismatch && files.length > 0) {
    const label = build.tool === 'gradle' ? 'Gradle' : build.tool === 'maven' ? 'Maven' : 'Maven or Gradle';
    issues.push({
      id: 'jvm-missing-test-commands',
      severity: 'warning',
      category: 'structure',
      title: 'Missing JVM Build and Test Commands',
      summary: `${label} build detected, but the instructions do not appear to name a command that runs the tests, such as "${preferred}".`,
      filePaths: allFilePaths,
      locations: [],
      evidence: [`${label} build file at the repository root; no ${label} test, check or verify command found in instructions.`],
      recommendation: `Add an instruction telling the agent to run "${preferred}" before it says a change is done.`,
      fixRecipe: `Before saying work is complete, run ${preferred} and make sure it passes.`,
      confidence: 0.8,
    });
  }

  // 3. Java version mismatch.
  if (build.javaVersion !== undefined) {
    const target = Number(build.javaVersion);
    const mentions: Array<{ f: InstructionFile; version: string; floor: boolean; index: number }> = [];
    for (const f of files) {
      for (const m of f.content.matchAll(JAVA_VERSION_RE)) {
        const end = m.index + m[0].length;
        const floor =
          FLOOR_AFTER_RE.test(f.content.slice(end, end + 16)) ||
          FLOOR_BEFORE_RE.test(f.content.slice(Math.max(0, m.index - 20), m.index));
        mentions.push({ f, version: javaMajor(m[1]!), floor, index: m.index });
      }
    }
    // A minimum ("Java 11+") agrees with any target at or above it.
    const agrees = (m: { version: string; floor: boolean }) =>
      m.floor ? Number(m.version) <= target : m.version === build.javaVersion;
    if (mentions.length > 0 && !mentions.some(agrees)) {
      const first = mentions[0]!;
      const line = lineOf(first.f.content, first.index);
      issues.push({
        id: 'jvm-java-version-mismatch',
        severity: 'warning',
        category: 'stale_instruction',
        title: 'Java Version Mismatch',
        summary: `Instructions mention Java ${first.version}, but ${build.versionSource} targets Java ${build.javaVersion}.`,
        filePaths: [first.f.path],
        locations: [{ filePath: first.f.path, startLine: line, endLine: line }],
        evidence: [`${build.versionSource} targets Java ${build.javaVersion}; instructions mention Java ${[...new Set(mentions.map((m) => m.version))].join(', ')}`],
        recommendation: `Update the instructions to the Java version the build targets (${build.javaVersion}).`,
        fixRecipe: `Target Java ${build.javaVersion}, as set in ${build.versionSource}.`,
        confidence: 0.75,
      });
    }
  }

  return issues;
}
